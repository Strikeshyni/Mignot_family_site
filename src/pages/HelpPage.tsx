import { useEffect } from 'react';
import '../styles/HelpPage.css';

type Props = {
  onOpenGenealogy: (mode: 'ajout' | 'modification') => void;
  onOpenGames: () => void;
};

const guideImage = (name: string) => new URL(`../assets/guide/${name}.png`, import.meta.url).href;

function GuideFigure({ name, alt, caption }: { name: string; alt: string; caption: string }) {
  return <figure className="help-figure"><img src={guideImage(name)} alt={alt} loading="lazy" /><figcaption>{caption}</figcaption></figure>;
}

export default function HelpPage({ onOpenGenealogy, onOpenGames }: Props) {
  useEffect(() => {
    const target = window.location.hash.slice(1);
    if (target) document.getElementById(target)?.scrollIntoView();
  }, []);
  const choose = (value: string) => {
    const targets: Record<string, string> = { ajouter: 'aide-ajouter-personne', modifier: 'aide-modifier-personne', quizz: 'jouer-au-quizz', admin: 'contacter-administrateur' };
    document.getElementById(targets[value])?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return <main className="help-page">
    <header className="help-header">
      <span className="help-eyebrow">CENTRE D’AIDE</span>
      <h1>Comment pouvons-nous vous aider ?</h1>
      <p>Retrouvez les étapes pour contribuer à l’arbre généalogique et profiter des mini-jeux.</p>
    </header>

    <section className="help-choice" aria-labelledby="help-choice-title">
      <h2 id="help-choice-title">J'ai besoin d'aide pour</h2>
      <div className="help-choice-grid">
        <button onClick={() => choose('ajouter')}><span>＋</span>Ajouter une nouvelle personne à l’arbre</button>
        <button onClick={() => choose('modifier')}><span>✎</span>Modifier la fiche d’une personne existante</button>
        <button onClick={() => choose('quizz')}><span>🎮</span>Créer ou rejoindre une partie de quizz</button>
        <button onClick={() => choose('admin')}><span>✉</span>Signaler un problème ou contacter Abel</button>
      </div>
    </section>

    <section className="help-section" id="ajouter-modifier">
      <div className="help-section-heading"><span>01</span><div><h2>Ajouter ou modifier une personne</h2><p>Les deux opérations se font depuis le formulaire de modification ou d'ajout d'informations.</p></div></div>
      <GuideFigure name="modification_button" alt="Emplacement du bouton de modification sur l’arbre généalogique" caption="Depuis l’arbre, cliquez sur « Ajouter ou modifier des informations »." />
      <GuideFigure name="choose_modif_or_add" alt="Choix entre nouvelle personne et recherche d’une personne existante" caption="Choisissez « Nouvelle personne » pour un ajout (cadre vert), ou sélectionnez une personne existante pour modifier ses informations (cadre bleu)." />
      <div className="help-two-columns">
        <article className="help-column" id="aide-modifier-personne">
          <div className="help-column-title"><span>✎</span><h3>Modifier la fiche d’une personne existante</h3></div>
          <p>Dans la fiche de la personne, cliquez sur « Modifier des informations ». Sélectionnez ensuite la personne concernée dans le formulaire et modifiez les champs ou la photo souhaités.</p>
          <GuideFigure name="fill_form" alt="Formulaire de modification d’une personne" caption="Modifiez les champs souhaités et, si besoin, remplacez la photo." />
          <GuideFigure name="send_button" alt="Bouton Envoyer du formulaire de modification" caption="Cliquez sur « Envoyer » pour transmettre les modifications." />
        </article>
        <article className="help-column" id="aide-ajouter-personne">
          <div className="help-column-title"><span>＋</span><h3>Ajouter une nouvelle personne à l’arbre</h3></div>
          <p>Remplissez au minimum les champs suivants :</p>
          <ul><li>Prénom</li><li>Nom</li><li>Date de naissance</li><li>Photo</li></ul>
          <p>Pour bien relier la personne à l’arbre, renseignez aussi son père, sa mère et son/sa conjoint(e), si elle en a un(e).</p>
          <GuideFigure name="add_form" alt="Formulaire d’ajout d’une personne" caption="Complétez les informations de la nouvelle personne et ses liens familiaux." />
          <GuideFigure name="send_button_2" alt="Bouton Envoyer du formulaire d’ajout" caption="Cliquez sur « Envoyer » pour valider l’ajout. Une erreur ? Pas de panique : la fiche pourra ensuite être modifiée." />
        </article>
      </div>
      <div className="help-validation">
        <h3>Confirmation de prise en compte</h3>
        <p>Après un ajout ou une modification, une fenêtre de confirmation vous indique que votre demande a bien été prise en compte et que l’arbre va être mis à jour.</p>
        <GuideFigure name="validation_popup" alt="Fenêtre confirmant la prise en compte d’une modification ou d’un ajout" caption="Exemple de fenêtre de confirmation." />
      </div>
      <button className="help-action" onClick={() => onOpenGenealogy('ajout')}>Ajouter une personne dans l’arbre →</button>
    </section>

    <section className="help-section" id="jouer-au-quizz">
      <div className="help-section-heading"><span>02</span><div><h2>Jouer au quizz</h2><p>Une partie se joue à plusieurs dans une room.</p></div></div>
      <ol className="help-steps">
        <li><strong>Ouvrez « Mini-jeux »</strong> grâce au bouton en haut à droite.</li>
        <li><strong>Renseignez un pseudonyme</strong> : c’est le nom visible par les autres joueurs.</li>
        <li><strong>Créez ou rejoignez une room existante.</strong></li>
        <li><strong>Créer une room :</strong> un numéro de room vous est attribué. Partagez-le aux membres avec qui vous souhaitez jouer. Vous pouvez aussi rendre la room privée : seuls les joueurs connaissant son numéro à 3 chiffres pourront la rejoindre.</li>
        <li><strong>Rejoindre une room :</strong> saisissez un numéro à 3 chiffres ou choisissez une room ouverte dans la liste.</li>
        <li><strong>Le chef de room</strong> (la personne qui l’a créée) démarre la partie et fait défiler les questions.</li>
      </ol>
      <div className="help-quiz-images">
        <GuideFigure name="quizz_pseudo" alt="Écran de saisie du pseudonyme" caption="1. Choisir le pseudonyme affiché aux autres joueurs." />
        <GuideFigure name="quizz_main_page" alt="Page d’accueil des mini-jeux avec les choix créer ou rejoindre une room" caption="2. Page d’accueil : créer une room ou rejoindre une partie existante." />
        <GuideFigure name="quizz_room" alt="Écran de room après sa création ou son ouverture" caption="3. Page de la room : retrouver les joueurs et les commandes de partie." />
        <GuideFigure name="quizz_join_room" alt="Écran pour rejoindre une room" caption="4. Rejoindre une room : saisir son code ou sélectionner une room disponible." />
      </div>
      <p className="help-enjoy">Et voilà, bon jeu ! Enjoy ^^</p>
      <aside className="help-disclaimer"><strong>À propos des questions</strong><p>Les quizz sont générés aléatoirement selon les informations présentes dans l’arbre généalogique. Les noms de jeunes filles sont volontairement utilisés pour ajouter de la difficulté. Si vous remarquez des erreurs, merci de mettre à jour l’information dans l’arbre généalogique. Si l’erreur est un bug, vous pouvez en informer l’administrateur.</p></aside>
      <button className="help-action" onClick={onOpenGames}>Accéder aux mini-jeux →</button>
    </section>

    <section className="help-section help-contact" id="contacter-administrateur">
      <div className="help-section-heading"><span>03</span><div><h2>Contacter un administrateur</h2><p>Une remarque, une idée ou un bug à signaler ?</p></div></div>
      <p>Vous avez envie de faire remonter quelque chose, voulez proposer des questions pour le mini-jeu ou avez remarqué un bug ? N’attendez plus et contactez Abel AUBRON, l’administrateur du site. Si le bouton ne fonctionne pas, vous pouvez aussi envoyer un email à l’adresse suivante : abel.aubron@gmail.com</p>
      <a className="help-contact-link" href="mailto:abel.aubron@gmail.com?subject=Contact%20depuis%20le%20site%20de%20g%C3%A9n%C3%A9alogie&body=Bonjour%20Abel%2C%0A%0A">✉ Écrire à Abel AUBRON</a>
    </section>
    <footer className="help-footer">Besoin d’autre chose ? Vous pouvez revenir à cette page à tout moment avec le bouton « Aide ».</footer>
  </main>;
}
